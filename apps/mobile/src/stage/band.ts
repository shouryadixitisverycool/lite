// The band in an assisted pull-up: a loop over the bar that both feet stand in.
import { archOf, type Rig } from "./body";
import type { Figure } from "./body/figure-data";
import type { Vec3 } from "./math";

/** Its two strands in front of the body, and the part under the feet. */
export function bandPath(rig: Rig, figure: Figure): [Vec3, Vec3][] {
  const left = archOf(rig, figure, 1);
  const right = archOf(rig, figure, -1);
  return [
    [[0.05, 2.1, 0.05], left],
    [[-0.05, 2.1, 0.05], right],
    [left, right],
  ];
}
