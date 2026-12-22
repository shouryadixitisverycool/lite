import {
  type CustomExerciseCreateFields,
  type CustomExercisePatch,
  type ExerciseItem,
  type ExerciseKind,
  equipmentLabel,
  isExerciseKind,
  MAX_TITLE_LENGTH,
  muscleLabel,
  normalizeSearchText,
  type StoredCustomExercise,
  searchExercises,
  type Uuid,
} from "@lite/core";

/** What the picker is filtering by. Null means "any". */
export interface PickerFilter {
  query: string;
  muscle: string | null;
  equipment: string | null;
  /** Only the user's own exercises, with archived ones in their own section. */
  mine: boolean;
}

export const NO_FILTER: PickerFilter = {
  query: "",
  muscle: null,
  equipment: null,
  mine: false,
};

export type PickerSectionKey = "recent" | "all" | "results" | "archived";

export interface PickerSection {
  key: PickerSectionKey;
  title: string;
  data: readonly ExerciseItem[];
}

/** How many recent exercises the picker shows above the full list. */
export const RECENT_IN_PICKER = 8;

export function isFiltering(filter: PickerFilter): boolean {
  return (
    filter.query.trim().length > 0 ||
    filter.muscle !== null ||
    filter.equipment !== null
  );
}

function countLabel(n: number, noun: string): string {
  return `${n} ${n === 1 ? noun : `${noun}s`}`;
}

/**
 * The picker's list. With nothing typed or chosen: recent exercises, then
 * everything A to Z. With a search or filter: one ranked list, recent ones
 * first within each match tier. "Mine" adds an archived section at the end.
 *
 * `catalog` must include archived custom exercises
 * (`mergeExerciseCatalog(custom, { includeArchived: true })`).
 */
export function pickerSections(
  catalog: readonly ExerciseItem[],
  filter: PickerFilter,
  recentIds: readonly Uuid[],
): PickerSection[] {
  const search = {
    query: filter.query,
    muscle: filter.muscle,
    equipment: filter.equipment,
    recentIds,
  };
  if (filter.mine) {
    const active = searchExercises(catalog, { ...search, customOnly: true });
    const archived = searchExercises(catalog, {
      ...search,
      customOnly: true,
      includeArchived: true,
    }).filter((e) => e.archived);
    const sections: PickerSection[] = [
      {
        key: "results",
        title: countLabel(active.length, "custom exercise"),
        data: active,
      },
    ];
    if (archived.length > 0)
      sections.push({ key: "archived", title: "Archived", data: archived });
    return sections;
  }
  if (isFiltering(filter)) {
    const results = searchExercises(catalog, search);
    return [
      {
        key: "results",
        title: countLabel(results.length, "exercise"),
        data: results,
      },
    ];
  }
  const visible = catalog.filter((e) => !e.archived && !e.hidden);
  const byId = new Map(visible.map((e) => [e.id, e]));
  const recent: ExerciseItem[] = [];
  for (const id of recentIds) {
    const item = byId.get(id);
    if (item && !recent.includes(item)) recent.push(item);
    if (recent.length === RECENT_IN_PICKER) break;
  }
  const sections: PickerSection[] = [];
  if (recent.length > 0)
    sections.push({ key: "recent", title: "Recent", data: recent });
  sections.push({ key: "all", title: "All exercises", data: visible });
  return sections;
}

/** The line under an exercise's name, like "Quadriceps · Barbell". */
export function exerciseSubtitle(item: ExerciseItem): string {
  const parts: string[] = [];
  if (item.primaryMuscles.length > 0)
    parts.push(item.primaryMuscles.map(muscleLabel).join(", "));
  if (item.equipment !== null) parts.push(equipmentLabel(item.equipment));
  return parts.join(" · ");
}

/**
 * What a screen reader says for a picker row. The row's own label replaces
 * the text inside it, so the muscles, equipment and "custom" go in here too,
 * like "Barbell Squat, Quadriceps, Barbell".
 */
export function exerciseA11yLabel(item: ExerciseItem): string {
  const parts = [item.name];
  if (item.source === "custom") parts.push("custom exercise");
  parts.push(...item.primaryMuscles.map(muscleLabel));
  if (item.equipment !== null) parts.push(equipmentLabel(item.equipment));
  return parts.join(", ");
}

/** The custom exercise form's state. */
export interface CustomExerciseDraft {
  name: string;
  kind: ExerciseKind;
  equipment: string | null;
  primaryMuscles: string[];
  secondaryMuscles: string[];
}

export function emptyDraft(name = ""): CustomExerciseDraft {
  return {
    name,
    kind: "weightReps",
    equipment: null,
    primaryMuscles: [],
    secondaryMuscles: [],
  };
}

export function draftFrom(exercise: StoredCustomExercise): CustomExerciseDraft {
  return {
    name: exercise.name,
    // A kind from a newer app shows as the default here, but kind is never
    // patched, so the stored value stays.
    kind: isExerciseKind(exercise.kind) ? exercise.kind : "weightReps",
    equipment: exercise.equipment,
    primaryMuscles: [...exercise.primaryMuscles],
    secondaryMuscles: [...exercise.secondaryMuscles],
  };
}

/**
 * Turns a muscle on or off in one slot. A muscle sits in one slot at most, so
 * turning it on as primary takes it out of secondary and the other way round.
 */
export function toggleMuscle(
  draft: CustomExerciseDraft,
  muscle: string,
  slot: "primary" | "secondary",
): CustomExerciseDraft {
  const key = slot === "primary" ? "primaryMuscles" : "secondaryMuscles";
  const other = slot === "primary" ? "secondaryMuscles" : "primaryMuscles";
  if (draft[key].includes(muscle))
    return { ...draft, [key]: draft[key].filter((m) => m !== muscle) };
  return {
    ...draft,
    [key]: [...draft[key], muscle],
    [other]: draft[other].filter((m) => m !== muscle),
  };
}

const HAS_LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/**
 * What two names must share to count as the same: case, spacing and
 * punctuation don't matter. A name with no letters or digits (only emoji or
 * symbols) compares as typed instead. Normalizing would leave it empty or with
 * just the invisible emoji variation selector (U+FE0F), and every such name
 * would clash with every other.
 */
function nameKey(name: string): string {
  const norm = normalizeSearchText(name);
  return HAS_LETTER_OR_DIGIT.test(norm) ? norm : name.trim().toLowerCase();
}

export type DraftCheck =
  | { ok: true; name: string }
  | { ok: false; error: string; archivedMatch?: StoredCustomExercise };

/**
 * Checks the form before saving. `existing` is every custom exercise the user
 * has, archived too; `selfId` is the one being edited.
 */
export function checkDraft(
  draft: CustomExerciseDraft,
  existing: readonly StoredCustomExercise[],
  selfId?: Uuid,
): DraftCheck {
  const name = draft.name.trim().replace(/\s+/g, " ");
  if (name.length === 0) return { ok: false, error: "Give it a name." };
  if (name.length > MAX_TITLE_LENGTH)
    return {
      ok: false,
      error: `Keep the name to ${MAX_TITLE_LENGTH} characters or fewer.`,
    };
  const key = nameKey(name);
  const clash = existing.find(
    (e) => e.id !== selfId && nameKey(e.name) === key,
  );
  // Offering to unarchive only makes sense when creating. While editing,
  // taking it would leave the form and drop the user's edits.
  if (clash?.archived && selfId === undefined)
    return {
      ok: false,
      error: `"${clash.name}" is in your archived exercises. Unarchive it instead?`,
      archivedMatch: clash,
    };
  if (clash?.archived)
    return {
      ok: false,
      error: `You already have an archived exercise called "${clash.name}".`,
    };
  if (clash)
    return {
      ok: false,
      error: `You already have an exercise called "${clash.name}".`,
    };
  return { ok: true, name };
}

export function createFields(
  draft: CustomExerciseDraft,
  name: string,
): CustomExerciseCreateFields {
  return {
    name,
    kind: draft.kind,
    equipment: draft.equipment,
    primaryMuscles: [...draft.primaryMuscles],
    secondaryMuscles: [...draft.secondaryMuscles],
  };
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Only the fields the user changed since the form opened, so a save that
 * changes nothing sends no op.
 *
 * `baseline` is the draft as the form first filled it in, not the row as it
 * is now. Sync can replace the row while the form is open (another phone
 * edited it), and diffing against that newer row would turn every field the
 * user never touched into a patch that undoes the other phone's change.
 *
 * Never includes `kind`, which can't change after creation
 * (docs/sync/data-model.md, "customExercise"). `name` is the checked name
 * from `checkDraft`.
 */
export function patchFields(
  baseline: CustomExerciseDraft,
  draft: CustomExerciseDraft,
  name: string,
): CustomExercisePatch {
  const patch: CustomExercisePatch = {};
  // Compare what was typed, so tidying a name nobody touched sends nothing.
  if (draft.name !== baseline.name && name !== baseline.name) patch.name = name;
  if (draft.equipment !== baseline.equipment) patch.equipment = draft.equipment;
  if (!sameList(draft.primaryMuscles, baseline.primaryMuscles))
    patch.primaryMuscles = [...draft.primaryMuscles];
  if (!sameList(draft.secondaryMuscles, baseline.secondaryMuscles))
    patch.secondaryMuscles = [...draft.secondaryMuscles];
  return patch;
}

/** "Barbell Bench Press - Medium Grip" as a title and a quieter line under it. */
export function splitName(
  name: string,
  equipment?: string | null,
): { title: string; detail: string | null } {
  const at = name.indexOf(" - ");
  const title = at > 0 ? name.slice(0, at) : name;
  const detail = [
    at > 0 ? name.slice(at + 3) : null,
    equipment && !title.toLowerCase().includes(equipment.toLowerCase())
      ? equipment
      : null,
  ].filter(Boolean);
  return { title, detail: detail.length > 0 ? detail.join("  ") : null };
}
