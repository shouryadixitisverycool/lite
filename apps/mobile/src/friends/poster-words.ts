// What a poster says about a workout's best set. Pure, so vitest runs it in Node.
import {
  betterLift,
  type FriendBestSet,
  formatWeight,
  type WeightUnit,
} from "@lite/core";
import { clockLabel, distanceLabel } from "./logic";

/**
 * The number that goes on the poster, its unit and what goes with it: "12",
 * "reps", "45 s". A weight is always in your own unit, so it goes without. Help
 * on an assisted machine isn't weight lifted, so there the reps are the number.
 */
export function bestWords(
  { set }: FriendBestSet,
  unit: WeightUnit,
): { big: string; unit: string; rest: string | null } {
  const { weightG, reps } = betterLift(set);
  const [distance, time] = [
    set.distanceM === null ? null : distanceLabel(set.distanceM),
    set.durationS === null ? null : clockLabel(set.durationS),
  ];
  const weight = weightG ? formatWeight(weightG, unit) : null;
  const count = reps === null ? null : `${reps} ${reps === 1 ? "rep" : "reps"}`;
  const all = [
    weightG && weightG > 0 ? weight : null,
    count,
    distance,
    time,
    weightG && weightG < 0 ? weight : null,
  ].filter((s) => s !== null);
  const [first = "Done", ...rest] = all;
  const [big = first, of = ""] = first.split(" ");
  return {
    big,
    unit: weightG && weightG > 0 ? "" : of,
    rest: rest.length > 0 ? rest.join(", ") : null,
  };
}

/** How wide a letter of the condensed face is, for each point of its size, rounded up. */
const LETTER = 0.52;

/** As big as a short text goes on one line, up to `most`. */
export const fitted = (text: string, width: number, most: number): number =>
  Math.max(24, Math.min(most, Math.floor(width / ([...text].length * LETTER))));
