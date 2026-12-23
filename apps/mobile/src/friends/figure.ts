// A friend as a figure: the lift they're on, or the muscles they worked lately.
import {
  type FriendBody,
  type FriendWork,
  gramsToUnit,
  MUSCLES,
  type WeightUnit,
} from "@lite/core";
import { loadBar, rigFor } from "../iron/load";
import type { FigureLoad, FigureSpec, Heat } from "../stage/engine";
import { figureLoad } from "../stage/figure-load";
import { bestSide, heatForExercise, yawFor } from "../stage/heat";
import {
  type MoveName,
  moveFor,
  ownMoveFor,
  type Tool,
  toolFor,
} from "../stage/moves";

const DAY_MS = 86_400_000;
/** What's left of a day's work halves in this many days. */
const HALF_LIFE_DAYS = 1.5;
/** Sets that light a muscle about two thirds of the way. A usual week shouldn't light everything. */
const SCALE = 8;
/**
 * Muscles that did less than this part of the most worked one stay their own
 * colour. As much work two days earlier is 0.4 of it, and still counts.
 */
const FAINT = 1 / 3;
/** Longer than a rest since their last set, and nobody is still lifting. */
export const LIFTING_MS = 10 * 60_000;

/** How much each muscle did lately, 0 to 1. Helping counts half. */
export function heatOfWork(work: readonly FriendWork[]): Heat {
  const did = MUSCLES.map((m) => {
    let sets = 0;
    for (const w of work) {
      const share = w.primaryMuscles.includes(m)
        ? 1
        : w.secondaryMuscles.includes(m)
          ? 0.5
          : 0;
      sets += w.sets * share * 0.5 ** (w.ageMs / DAY_MS / HALF_LIFE_DAYS);
    }
    return sets;
  });
  // By sets, because the colours of a lot and a whole lot are nearly the same.
  const least = Math.max(...did) * FAINT;
  return did.map((sets) => {
    const heat = 1 - Math.exp(-sets / SCALE);
    return sets < least || heat < 0.05 ? 0 : heat;
  });
}

/** The muscles that did the most, for saying it in words. */
export const mostWorked = (heat: Heat, max = 3): string[] =>
  MUSCLES.map((m, i) => ({ m, h: heat[i] ?? 0 }))
    .filter(({ h }) => h > 0)
    .sort((a, b) => b.h - a.h)
    .slice(0, max)
    .map(({ m }) => m);

export interface FriendFigure {
  move: MoveName;
  /** Repeats the move. If not, they stand. */
  lifting: boolean;
  heat: Heat;
  tool: Tool;
  load: FigureLoad | undefined;
  /** The set they last did. Null when it's about recent work. */
  setId: string | null;
}

/** Standing, with what they worked lately. */
export const friendAtRest = (body: FriendBody | undefined): FriendFigure => ({
  move: "idle",
  lifting: false,
  heat: heatOfWork(body?.work ?? []),
  tool: "none",
  load: undefined,
  setId: null,
});

/** The lift they're on. They stand once it's been a while, or when nobody knows how it goes. */
export function friendLifting(
  body: FriendBody | undefined,
  unit: WeightUnit,
): FriendFigure {
  const lift = body?.lift;
  if (!lift) return friendAtRest(body);
  const { exercise, set, ageMs } = lift;
  const rig = rigFor(exercise.equipment, unit, exercise.kind);
  const move = rig.kind === "body" ? ownMoveFor(exercise) : moveFor(exercise);
  const lifting = ageMs < LIFTING_MS && move !== "idle";
  const grams = Math.max(0, set.weightG ?? 0);
  return {
    move: lifting ? move : "idle",
    lifting,
    heat: heatForExercise(exercise),
    tool: lifting ? toolFor(rig) : "none",
    load: figureLoad({
      plates:
        rig.kind === "bar"
          ? loadBar(gramsToUnit(grams, unit), rig.bars, unit).plates
          : [],
      unit,
      ez: rig.kind === "bar" && rig.ez === true,
      grams,
    }),
    setId: set.id,
  };
}

/** How they stand in a scene, with the muscles that worked towards you. */
export const friendSpec = (
  f: FriendFigure,
  training: boolean,
): Pick<
  FigureSpec,
  "move" | "motion" | "yaw" | "heat" | "tool" | "load" | "ring"
> => ({
  move: f.move,
  motion: f.lifting ? "reps" : "still",
  yaw: f.lifting
    ? yawFor(f.move, f.heat)
    : bestSide(f.heat) === "back"
      ? Math.PI - 0.3
      : -0.2,
  heat: f.heat,
  tool: f.tool,
  load: f.load,
  ring: training ? { progress: 1, tone: "heat", pulse: true } : null,
});
