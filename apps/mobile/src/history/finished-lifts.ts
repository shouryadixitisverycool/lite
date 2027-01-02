// What a finished workout's page says about each exercise: which record says the most, and how to say it. Free of React.
import {
  betterLift,
  compareLifts,
  type ExerciseItem,
  type ExercisePrBests,
  isAnySideLogged,
  isSplit,
  type PrKind,
  resolveExercise,
  type SelfWorkoutDetail,
  type SelfWorkoutDetailEntry,
  type SelfWorkoutDetailSet,
  type Uuid,
  type WeightUnit,
} from "@lite/core";
import { groupSupersets, noteText } from "../friends/stats";
import { doneLifts, type LiftView } from "../home/lifts";
import { tie } from "../ui/tie";
import {
  bestsOf,
  earnedReps,
  NO_HELP,
  type RecordRow,
  recordRows,
} from "../workout/summary-logic";

/** More weight on the bar means the most. Most in one set is mostly the same news again. */
const ORDER: readonly PrKind[] = [
  "weight",
  "oneRm",
  "reps",
  "duration",
  "distance",
  "volume",
];
const WORDS: Partial<Record<PrKind, string>> = {
  weight: "Heaviest yet",
  oneRm: "Estimated max",
  reps: "Most reps",
  duration: "Longest yet",
  volume: "Most in one set",
};

export interface RecordWords {
  kind: PrKind;
  /** "87.5 kg" */
  now: string;
  /** "Heaviest yet" */
  label: string;
  /** "85 kg" */
  was: string | null;
}

/** A row's unit goes with its new number. */
const oldUnit = (r: RecordRow) =>
  r.kind === "reps" ? (r.before === "1" ? "rep" : "reps") : r.unit;
const withUnit = (value: string, unit: string) =>
  tie(unit ? `${value} ${unit}` : value);

/** One exercise's records, the one that says the most first. */
export const ranked = (rows: readonly RecordRow[]): RecordWords[] =>
  // A gain too small to see after rounding isn't news.
  rows
    .filter((r) => r.before !== r.after)
    .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))
    .map((r) => ({
      kind: r.kind,
      now: withUnit(r.after, r.unit),
      // Less help has words of its own.
      label:
        r.after === NO_HELP
          ? "First time without help"
          : r.label.startsWith("Help") || r.label.startsWith("Reps,")
            ? r.label
                .replace("Help", "Least help yet")
                .replace("Reps,", "Most reps with")
            : (WORDS[r.kind] ?? r.label),
      was: r.before === null ? null : withUnit(r.before, oldUnit(r)),
    }));

/** The set that did it, or else the best one. */
export function topSet(
  sets: readonly SelfWorkoutDetailSet[],
  kind: PrKind | null,
): SelfWorkoutDetailSet | null {
  const logged = sets.filter(isAnySideLogged);
  const working = logged.filter((s) => s.type !== "warmup");
  const all = working.length > 0 ? working : logged;
  const did = kind ? all.filter((s) => s.prKinds.includes(kind)) : [];
  // The last one beat the ones before it.
  return (
    did.at(-1) ??
    [...all].sort(
      (a, b) =>
        compareLifts(betterLift(a), betterLift(b)) ||
        (b.durationS ?? 0) - (a.durationS ?? 0),
    )[0] ??
    null
  );
}

/** One exercise of it. */
export interface Lift {
  entry: SelfWorkoutDetailEntry;
  name: string;
  item: ExerciseItem | null;
  /** Null when it only has a note. */
  view: LiftView | null;
  /** The one that says the most first. */
  records: RecordWords[];
  /** The set that says the most. */
  top: SelfWorkoutDetailSet | null;
  /** The others in its superset. */
  with: string[];
}

/** What the page says about each exercise. */
export function liftsOf(
  detail: SelfWorkoutDetail & {
    /** Only for exercises that set a record. */
    before: Record<Uuid, ExercisePrBests>;
    custom: Parameters<typeof resolveExercise>[1];
  },
  unit: WeightUnit,
): Lift[] {
  const { before, custom } = detail;
  const views = new Map(
    doneLifts(detail, custom as Parameters<typeof doneLifts>[1]).map((v) => [
      v.key,
      v,
    ]),
  );
  const nameOf = (e: SelfWorkoutDetailEntry) =>
    e.exerciseName ??
    detail.customExerciseNames[e.exerciseId] ??
    "Unknown exercise";
  // An exercise with nothing logged stays out, unless its note has something to say.
  const shown = detail.entries.filter(
    (e) => e.sets.some(isAnySideLogged) || noteText(e.notes),
  );
  const supersets = groupSupersets(shown, (e) => e.supersetGroup);
  return shown.map((entry) => {
    const old = before[entry.id];
    const countedOf = (e: SelfWorkoutDetailEntry) =>
      e.sets.filter((s) => isAnySideLogged(s) && s.type !== "warmup");
    const counted = countedOf(entry);
    const same = detail.entries.filter(
      (o) => o.exerciseId === entry.exerciseId,
    );
    const records = old
      ? ranked(
          recordRows(
            [...new Set(entry.sets.flatMap((s) => s.prKinds))],
            old,
            {
              ...bestsOf(counted, entry.effectiveSides, entry.assisted),
              hasSplitSet: same.some((o) => o.sets.some(isSplit)),
            },
            unit,
            entry.assisted
              ? earnedReps(same.flatMap(countedOf), old, counted)
              : null,
          ),
        )
      : [];
    const kind = records[0]?.kind ?? null;
    return {
      entry,
      name: nameOf(entry),
      item: resolveExercise(entry.exerciseId, custom) ?? null,
      view: views.get(entry.id) ?? null,
      records,
      top: topSet(entry.sets, kind),
      with:
        supersets
          .find((g) => g.items.includes(entry))
          ?.items.filter((o) => o !== entry)
          .map(nameOf) ?? [],
    };
  });
}

/** "Estimated max 104 kg, was 101 kg", or "Most reps, 8 reps, was 7 reps". */
export const recordLine = (r: RecordWords) =>
  // "First time without help" says what you lifted too.
  `${r.label}${r.now === tie(NO_HELP) ? "" : `${r.kind === "reps" ? "," : ""} ${r.now}`}${r.was ? `, was ${r.was}` : ""}`;
