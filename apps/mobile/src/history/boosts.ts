// The words for Home's one line. Core picks the fact (docs/achievements.md,
// "Boosts"). Free of React Native so vitest runs it in Node.
import {
  ACHIEVEMENTS,
  type Boost,
  formatWeight,
  gramsToUnit,
  type MilestoneNearBoost,
  type WeightUnit,
} from "@lite/core";
import { distanceLabel, namesLabel } from "../friends/logic";
import { countLabel, groupDigits } from "../friends/stats";

/** "Jun and Mira", then "Jun and 2 others". A name that hasn't arrived is only counted. */
function people(from: readonly { displayName: string | null }[]): string {
  const names = from.flatMap((p) => p.displayName ?? []);
  const shown = names.slice(0, from.length === 2 ? 2 : 1);
  const others = from.length - shown.length;
  if (shown.length === 0)
    return from.length === 1 ? "someone" : `${others} people`;
  return others === 0
    ? namesLabel(shown)
    : `${shown[0]} and ${countLabel(others, "other")}`;
}

/** The article for a number read aloud: "an 80 kg", "a 100 kg". */
const aOrAn = (n: number) => (String(n).startsWith("8") ? "an" : "a");

function milestoneText(
  { achievementId, achievementName, metric, next }: MilestoneNearBoost,
  unit: WeightUnit,
): string | null {
  const goal = groupDigits(next.threshold);
  // "A city bus", where the number alone says little.
  const label = ACHIEVEMENTS.find((a) => a.id === achievementId)?.tiers.find(
    (t) => t.id === next.tierId,
  )?.label;
  const thing = label && label.charAt(0).toLowerCase() + label.slice(1);
  switch (metric) {
    case "workouts":
      return `One more workout makes ${goal}`;
    case "weeks":
      return achievementId === "week_streak"
        ? `One more week makes ${goal} in a row`
        : `One more week of training makes ${goal}`;
    case "records":
      return `One more record makes ${goal}`;
    case "exercises":
      return `One new exercise makes ${goal} you've tried`;
    case "shared_workouts":
      return `One more workout with a friend makes ${goal}`;
    case "reps":
      return `One more pull-up than your best makes ${goal}`;
    case "volume": {
      // Rounded up, so it's never short of the goal.
      const left = Math.ceil(gramsToUnit(next.remaining, unit));
      return `Your total is ${groupDigits(left)} ${unit} short of ${thing}`;
    }
    case "distance": {
      const left = distanceLabel(Math.ceil(next.remaining / 10) * 10);
      return thing
        ? `${left} more makes ${thing} in total`
        : `${left} more makes ${distanceLabel(next.threshold)} in total`;
    }
    case "weight": {
      // In the unit of your plates, like the goal: 100 kg and 225 lb are the same tier.
      const plates = next.unit ?? unit;
      const lift = gramsToUnit(next.threshold, plates);
      return `${formatWeight(next.remaining, plates)} over your best is ${aOrAn(
        lift,
      )} ${lift} ${plates} ${achievementName.toLowerCase()}`;
    }
    // Core never says these are near.
    case "times":
    case "cheers":
      return null;
  }
}

/** One plain sentence, or null when there's nothing to say. */
export function boostText(boost: Boost, unit: WeightUnit): string | null {
  switch (boost.kind) {
    case "best_week":
      return boost.isBestEver
        ? "Your biggest week ever by weight lifted"
        : `Your biggest week in ${boost.sinceWeeks} weeks by weight lifted`;
    case "milestone_near":
      return milestoneText(boost, unit);
    case "lift_near_record":
      return boost.exerciseName
        ? `You're close to your best ${boost.exerciseName}`
        : null;
    case "friends_trained_today":
      return `${people(boost.friends)} trained today`;
    case "recent_cheers":
      return `${countLabel(boost.count, "reaction")} from ${people(boost.from)} in the last 7 days`;
    case "longest_streak":
      return `${boost.weeks} weeks in a row is your longest yet`;
  }
}

/** Whether the line is about someone in `ids`, such as a friend you just removed. */
export function boostNames(boost: Boost, ids: ReadonlySet<string>): boolean {
  const named =
    boost.kind === "friends_trained_today"
      ? boost.friends
      : boost.kind === "recent_cheers"
        ? boost.from
        : [];
  return named.some((p) => ids.has(p.ownerId));
}
