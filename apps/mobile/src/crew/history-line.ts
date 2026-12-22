import type { FigureSpec } from "@/stage/engine";
import type { Person } from "@/stage/people";
import type { Heat } from "./heat";

/** Your last few selves, newest in front, walking back into the room. */
export function lineUp(
  person: Person,
  heats: readonly { id: string; heat: Heat }[],
): FigureSpec[] {
  return heats.slice(0, 5).map(({ id, heat }, i) => ({
    id: `past:${id}`,
    person,
    at: [
      (i % 2 === 0 ? -1 : 1) * (i === 0 ? 0 : 0.42 + i * 0.13),
      0.5 - i * 0.95,
    ],
    heat,
    yaw: (i % 2 === 0 ? 1 : -1) * 0.12,
  }));
}
