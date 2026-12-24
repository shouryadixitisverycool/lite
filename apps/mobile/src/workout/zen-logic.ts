// Pure rules of the Zen screen (docs/UI.md, "Zen"). Free of React Native so vitest runs them in Node.
import {
  type ExerciseKind,
  gramsToUnit,
  type RestTimer,
  type WeightUnit,
} from "@lite/core";
import { type Kit, loadBar } from "../iron/load";
import type { Focus } from "./logic";
import { type Checkable, isDone, onSide } from "./parts";
import type { Stopwatch } from "./stopwatch";

const KINDS: ReadonlySet<string> = new Set<ExerciseKind>([
  "weightReps",
  "repsOnly",
  "weightedBodyweight",
  "assistedBodyweight",
  "duration",
]);

/** Zen has no control for a distance, a weight with a time, or a kind this app doesn't know. */
export const canLogInZen = (kind: string | null | undefined): boolean =>
  KINDS.has(kind ?? "");

/** Zen shows only what's left to do, so a pick of a logged set or side, or an empty exercise, doesn't count. */
export function openFocus(
  entries: readonly {
    id: string;
    sets: readonly (Checkable & { id: string })[];
  }[],
  focus: Focus,
): Focus {
  const entry = entries.find((e) => e.id === focus?.entryId);
  if (!focus || !entry || entry.sets.length === 0) return null;
  const set = entry.sets.find((s) => s.id === focus.setId);
  if (!set || isDone(set)) return { entryId: entry.id, setId: null };
  // The other side is still open.
  return focus.side && onSide(set, focus.side).completedAt !== null
    ? { entryId: entry.id, setId: set.id }
    : focus;
}

/** "Add 2.5 kg each side". Null when nothing changes, or the bar or the plates for it aren't known. */
export function loadChange(
  fromG: number | null,
  toG: number | null,
  unit: WeightUnit,
  kit: Kit,
  /** The bar you use for a total, or null if you never chose. */
  barFor: (total: number) => number | null,
): string | null {
  if (fromG === null || toG === null) return null;
  const load = (grams: number) => {
    const total = gramsToUnit(grams, unit);
    return loadBar(
      total,
      { bars: kit.barbell, plates: kit.plates },
      barFor(total),
    );
  };
  const [from, to] = [load(fromG), load(toG)];
  if (from.bar !== to.bar || from.odd !== 0 || to.odd !== 0) return null;
  const side = (plates: number[]) => plates.reduce((a, b) => a + b, 0);
  const by = Math.round((side(to.plates) - side(from.plates)) * 100) / 100;
  if (by === 0) return null;
  return `${by > 0 ? "Add" : "Take off"} ${Math.abs(by)} ${unit} each side`;
}

/** The accent's height, 0 to 1. It moves in a straight line until `endsAt`, and stays there. */
export interface Level {
  startsAt: number;
  endsAt: number;
  /** A rest fills the screen, a timed set empties it. */
  fills: boolean;
}

export const restLevel = ({ endsAt, readyMs }: RestTimer): Level => ({
  startsAt: endsAt - readyMs,
  endsAt,
  fills: true,
});

/** Null without a planned time: then the screen stays full. */
export const holdLevel = ({ startedAt, targetS }: Stopwatch): Level | null =>
  targetS === null
    ? null
    : { startsAt: startedAt, endsAt: startedAt + targetS * 1000, fills: false };

export function levelAt(level: Level, nowMs: number): number {
  const { startsAt, endsAt, fills } = level;
  const gone = Math.min(
    1,
    Math.max(0, (nowMs - startsAt) / (endsAt - startsAt)),
  );
  return fills ? gone : 1 - gone;
}

/** The same in tenths, for Remove animations. It gets to the end only at the end. */
export function steppedLevelAt(level: Level, nowMs: number): number {
  const tenths = levelAt(level, nowMs) * 10;
  return (level.fills ? Math.floor(tenths) : Math.ceil(tenths)) / 10;
}

/** The big number's size, in hundredths of the screen's width: as large as its characters allow. */
export function numberSize(text: string, hasUnit = false): number {
  const width = [...text].reduce(
    (sum, c) => sum + (/[.:]/.test(c) ? 0.2 : 0.42),
    hasUnit ? 0.12 : 0,
  );
  return Math.min(70, 82 / width);
}
