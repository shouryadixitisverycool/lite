// Still pictures of you for the list. Each is drawn once and kept, as for Home's week and a friend's poster.
import type { WeightUnit } from "@lite/core";
import type { Scene } from "@/stage/engine";
import { heatForExercise } from "@/stage/heat";
import { moveOf } from "@/stage/moves";
import { me } from "@/stage/people";
import {
  doingSet,
  figureSpec,
  type PersonFigure,
  standing,
} from "@/stage/person-figure";
import { usePicture } from "@/stage/stills";
import { useRoom } from "@/stage/use-room";
import type { Best } from "./trained";

/** Pixels a side. Every other size opens the 3D again, so there are only two. */
export const SMALL = 256;
export const LARGE = 640;

const LEGS = new Set([
  "quadriceps",
  "hamstrings",
  "glutes",
  "calves",
  "adductors",
  "abductors",
]);

/** The part of a standing body a small picture shows, in metres. Arm day is up close, so it doesn't look like every other day. */
export function frameOf(muscles: readonly string[]) {
  const legs = muscles.filter((m) => LEGS.has(m)).length;
  if (legs === 0 && muscles.length > 0) return { y: 1.37, height: 1.18 };
  if (legs > 0 && legs === muscles.length) return { y: 0.58, height: 1.24 };
  return FULL;
}
export const FULL = { y: 0.935, height: 2.07 };

const sceneOf = (
  figure: PersonFigure,
  room: number,
  frame?: { y: number; height: number },
): Omit<Scene, "room"> => {
  const person = me();
  const { tall = 1.95, wide = 1.3 } = moveOf(figure.move);
  return {
    figures: [
      { id: person.id, person, at: [0, 0], ...figureSpec(figure, false) },
    ],
    camera: {
      at: [0, frame?.y ?? tall / 2 - 0.04, 0],
      height: frame?.height ?? tall + 0.12,
      width:
        frame?.height ??
        Math.max(
          figure.lifting ? wide + room : 0.9,
          figure.tool === "bar" ? 1.7 : 0,
        ),
    },
    floor: { radius: figure.lifting ? 0.45 : 0 },
  };
};

/** You doing that set, with its weight. */
export function useLiftPicture(
  best: Best | null,
  unit: WeightUnit,
  px: number,
  ground?: string,
) {
  return usePicture(
    best?.item ? ["did", best.item.id, best.weightG, unit].join("|") : null,
    useRoom(ground),
    () =>
      sceneOf(
        doingSet(
          best?.item as NonNullable<Best["item"]>,
          { id: best?.setId ?? "", weightG: best?.weightG ?? null },
          unit,
        ),
        0.3,
      ),
    px,
  );
}

/** You standing, with what you trained lit up. */
export function useBodyPicture(
  muscles: readonly string[],
  px: number,
  ground?: string,
  frame: { y: number; height: number } = frameOf(muscles),
) {
  return usePicture(
    ["stood", frame.y, ...[...muscles].sort()].join("|"),
    useRoom(ground),
    () => sceneOf(standing(heatOf(muscles)), 0, frame),
    px,
  );
}

export const heatOf = (muscles: readonly string[]) =>
  heatForExercise({ primaryMuscles: muscles, secondaryMuscles: [] });

/** Where the same lift ends up on the workout's page. */
export function liftFrame(best: Best, unit: WeightUnit) {
  if (!best.item) return undefined;
  const figure = doingSet(
    best.item,
    { id: best.setId, weightG: best.weightG },
    unit,
  );
  const { tall = 1.95 } = moveOf(figure.move);
  const { camera } = sceneOf(figure, 0.3);
  return {
    y: tall / 2 - 0.04,
    height: Math.max(camera.height, camera.width ?? 0),
    stage: { y: tall / 2 - 0.05, height: tall + 0.28 },
    doing: { item: best.item, id: best.setId, weightG: best.weightG },
  };
}
