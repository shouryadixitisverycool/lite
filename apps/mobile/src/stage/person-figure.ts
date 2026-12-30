// Someone doing a lift, or standing with the muscles they worked lit up.
import { type ExerciseItem, gramsToUnit, type WeightUnit } from "@lite/core";
import { loadBar, rigFor } from "../iron/load";
import { isAssisted } from "../workout/help";
import type { FigureLoad, FigureSpec, Heat } from "./engine";
import { figureLoad } from "./figure-load";
import { bestSide, heatForExercise, yawFor } from "./heat";
import {
  helpedMove,
  type MoveName,
  moveFor,
  ownMoveFor,
  shownMoveFor,
  type Tool,
  toolFor,
} from "./moves";

type Exercise = Pick<
  ExerciseItem,
  "name" | "kind" | "equipment" | "primaryMuscles" | "secondaryMuscles"
>;

export interface PersonFigure {
  /** The exercise. Another one starts at its own angle. Empty when it isn't about one. */
  about: string;
  move: MoveName;
  /** Repeats the move. If not, they stand. */
  lifting: boolean;
  heat: Heat;
  tool: Tool;
  load: FigureLoad | undefined;
  /** The set they last did. Null when it isn't about one. */
  setId: string | null;
}

export const standing = (heat: Heat): PersonFigure => ({
  about: "",
  move: "idle",
  lifting: false,
  heat,
  tool: "none",
  load: undefined,
  setId: null,
});

/** Doing a set, with the closest move for its muscle when the name doesn't say. A stretch only stands. */
export function doingSet(
  exercise: Exercise,
  set: { id: string; weightG: number | null },
  unit: WeightUnit,
): PersonFigure {
  const rig = rigFor(exercise.equipment, unit, exercise.kind);
  const grams = set.weightG ?? 0;
  const move = helpedMove(
    rig.kind === "body" ? ownMoveFor(exercise) : moveFor(exercise),
    rig,
    grams,
  );
  const still = {
    ...standing(heatForExercise(exercise)),
    about: exercise.name,
    setId: set.id,
  };
  if (move === "idle") return still;
  return {
    ...still,
    move,
    lifting: true,
    tool: toolFor(rig),
    load: figureLoad({
      plates:
        rig.kind === "bar" && grams > 0
          ? loadBar(gramsToUnit(grams, unit), rig).plates
          : [],
      unit,
      ez: rig.kind === "bar" && rig.ez === true,
      grams,
    }),
  };
}

/** Showing how an exercise goes, with a light weight. */
export function showing(exercise: Exercise, unit: WeightUnit): PersonFigure {
  const rig = rigFor(exercise.equipment, unit, exercise.kind);
  const grams = isAssisted(exercise.kind) ? -20_000 : 10_000;
  const shown = shownMoveFor(exercise, rig);
  const move = shown && helpedMove(shown, rig, grams);
  const still = {
    ...standing(heatForExercise(exercise)),
    about: exercise.name,
  };
  if (!move || move === "idle") return still;
  return {
    ...still,
    move,
    lifting: true,
    tool: toolFor(rig),
    load: figureLoad({
      plates: rig.kind === "bar" ? [unit === "kg" ? 10 : 25] : [],
      unit,
      ez: rig.kind === "bar" && rig.ez === true,
      grams,
    }),
  };
}

/** How they stand in a scene, with the muscles that worked towards you. */
export const figureSpec = (
  f: PersonFigure,
  training: boolean,
): Pick<
  FigureSpec,
  "about" | "move" | "motion" | "yaw" | "heat" | "tool" | "load" | "ring"
> => ({
  about: f.about,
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
