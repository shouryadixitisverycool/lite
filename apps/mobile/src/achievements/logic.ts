// The words and numbers for achievements. Core decides what is reached
// (docs/achievements.md). Free of React Native so vitest runs it in Node.
import {
  ACHIEVEMENTS,
  type Achievement,
  type AchievementMetric,
  type AchievementTier,
  gramsToUnit,
  type NewAchievement,
  type WeightUnit,
} from "@lite/core";
import { countLabel, groupDigits } from "../friends/stats";

export interface Amount {
  number: string;
  /** Shown small under the number: "kg", "t", "km". */
  unit: string | null;
}

type Round = (n: number) => number;

const TONNE_G = 1_000_000;
/** The gap "Welcome back" is about, in days (core's rule). */
const COMEBACK_DAYS = 28;

const digits = (n: number): string =>
  Number.isInteger(n) ? groupDigits(n) : String(n);

/** `value` in units of `per`: one decimal below 100, whole from there. */
const total = (value: number, per: number, round: Round): string =>
  digits(
    value < per * 100 ? round((value * 10) / per) / 10 : round(value / per),
  );

/**
 * A value in its metric's own unit. Totals are tonnes and lifts are the unit
 * of their plates, whatever the app is set to, because the goals are set that
 * way. `round` is down for what you have, so it never looks reached too early.
 */
function amount(
  metric: AchievementMetric,
  value: number,
  plates: WeightUnit | null,
  round: Round = Math.round,
): Amount {
  switch (metric) {
    case "volume":
      return { number: total(value, TONNE_G, round), unit: "t" };
    case "distance":
      return { number: total(value, 1000, round), unit: "km" };
    case "weight": {
      const unit = plates ?? "kg";
      const weight = Math.round(gramsToUnit(value, unit) * 100) / 100;
      return { number: digits(weight), unit };
    }
    default:
      return { number: groupDigits(value), unit: null };
  }
}

const inWords = ({ number, unit }: Amount): string =>
  unit ? `${number} ${unit}` : number;

type Kind = Pick<Achievement, "id" | "metric">;
type Tier = Pick<AchievementTier, "id" | "threshold" | "unit">;
type NamedTier = Tier & Pick<AchievementTier, "label">;

/** What a tier's plate says. */
export const plateOf = ({ id, metric }: Kind, tier: Tier): Amount =>
  id === "comeback"
    ? { number: String(COMEBACK_DAYS), unit: "days" }
    : amount(metric, tier.threshold, tier.unit);

/** Shorter names where core's don't fit under a plate. */
const SHORT_NAMES: Readonly<Record<string, string>> = {
  triple_record: "Three records at once",
  trained_together: "Trained with a friend",
};
export const nameOf = ({ id, name }: Pick<Achievement, "id" | "name">) =>
  SHORT_NAMES[id] ?? name;

/** What you did to reach a tier: "50 workouts", "100 kg squat", "A city bus". */
export function tierTitle(
  a: Pick<Achievement, "id" | "metric" | "name">,
  tier: NamedTier,
): string {
  if (tier.label) return tier.label;
  const n = tier.threshold;
  switch (a.id) {
    case "weeks_trained":
      return `${countLabel(n, "week")} trained`;
    case "week_streak":
      return `${countLabel(n, "week")} in a row`;
    case "comeback":
      return "Welcome back";
    case "workouts":
      return countLabel(n, "workout");
    case "records":
      return countLabel(n, "record");
    case "triple_record":
      return n === 1
        ? "Three records in one workout"
        : `${n} workouts with three records`;
    case "pull_ups":
      return `${countLabel(n, "pull-up")} in a set`;
    case "exercises_tried":
      return `${countLabel(n, "exercise")} tried`;
    case "whole_body_week":
      return n === 1 ? "Whole body in a week" : `${n} whole body weeks`;
    case "trained_together":
      return `${countLabel(n, "workout")} with a friend`;
    case "cheers_given":
      return `${countLabel(n, "cheer")} given`;
    case "cheers_received":
      return `${countLabel(n, "cheer")} received`;
    case "distance":
      return `${inWords(plateOf(a, tier))} covered`;
    default:
      return `${inWords(plateOf(a, tier))} ${a.name.toLowerCase()}`;
  }
}

/** The number behind a tier that is named after a thing: "12 t", with the pounds when the app is in lb. */
export function tierDetail(
  a: Kind,
  tier: NamedTier,
  unit: WeightUnit,
): string | null {
  if (!tier.label) return null;
  const goal = inWords(plateOf(a, tier));
  return a.metric === "volume" && unit === "lb"
    ? `${goal}, ${groupDigits(gramsToUnit(tier.threshold, "lb"))} lb`
    : goal;
}

/** "31 of 50", "77.5 of 80 kg", or "All reached". */
export function progressText(a: Achievement): string {
  if (!a.next) return a.tiers.length === 1 ? "Reached" : "All reached";
  const goal = inWords(amount(a.metric, a.next.threshold, a.next.unit));
  return `${amount(a.metric, a.value, a.next.unit, Math.floor).number} of ${goal}`;
}

/** What you have now, for the big plate on an achievement's page. */
export const amountSoFar = (a: Achievement): Amount =>
  amount(a.metric, a.value, a.next?.unit ?? null, Math.floor);

const COUNTED: Partial<Record<AchievementMetric, string>> = {
  weeks: "week",
  records: "record",
  exercises: "exercise",
  reps: "rep",
  cheers: "cheer",
};

/** "1 workout to go", "328 t to go". Null once every tier is reached. */
export function toGo(a: Achievement): string | null {
  if (!a.next) return null;
  const { remaining, unit } = a.next;
  const left = amount(a.metric, remaining, unit, Math.ceil);
  if (left.unit) return `${inWords(left)} to go`;
  const word =
    a.id === "whole_body_week" ? "week" : (COUNTED[a.metric] ?? "workout");
  return `${countLabel(remaining, word)} to go`;
}

/** The tier after one that was reached: "100 is next". Null after the last. */
export function nextText(a: Kind, tier: Tier): string | null {
  const tiers = ACHIEVEMENTS.find((d) => d.id === a.id)?.tiers ?? [];
  const next = tiers[tiers.findIndex((t) => t.id === tier.id) + 1];
  if (!next) return null;
  if (a.metric === "weight")
    return `${tier.unit === "lb" ? next.thresholdLb : next.threshold / 1000} is next`;
  return `${inWords(amount(a.metric, next.threshold, null))} is next`;
}

/** The highest tier reached, or null. */
export const topTier = (a: Achievement): AchievementTier | null =>
  a.tiers.findLast((t) => t.earned !== null) ?? null;

/**
 * Sorts the list for the grid. `nextUp` is the closest one already started.
 * "Welcome back" stays out until it's reached: nobody should aim for a month off.
 */
export function collection(list: readonly Achievement[]): {
  nextUp: Achievement | null;
  yours: Achievement[];
  notYet: Achievement[];
} {
  let nextUp: Achievement | null = null;
  for (const a of list)
    if ((a.next?.fraction ?? 0) > (nextUp?.next?.fraction ?? 0)) nextUp = a;
  return {
    nextUp,
    yours: list.filter((a) => a.tiersEarned > 0),
    notYet: list.filter((a) => a.tiersEarned === 0 && a.id !== "comeback"),
  };
}

/** A tier that one workout reached. */
export type Reached = Pick<NewAchievement, "id" | "name" | "metric"> & {
  tier: AchievementTier;
};

/** What one workout reached, the highest tier of each. Cheers come on other days, so they stay out. */
export const reachedBy = (
  list: readonly Achievement[],
  workoutId: string,
): Reached[] =>
  list.flatMap((a) => {
    const tier = a.tiers.findLast((t) => t.earned?.workoutId === workoutId);
    return tier && a.metric !== "cheers" ? [{ ...a, tier }] : [];
  });

/** The one furthest up its ladder first. It gets the big plate. */
export function biggestFirst(reached: readonly Reached[]): Reached[] {
  const height = ({ id, tier }: Reached) =>
    ACHIEVEMENTS.find((d) => d.id === id)?.tiers.findIndex(
      (t) => t.id === tier.id,
    ) ?? 0;
  return [...reached].sort((a, b) => height(b) - height(a));
}

/** What the moment says to a screen reader. */
export const reachedLabel = (reached: readonly Reached[]): string =>
  `Reached today: ${reached
    .map((r) =>
      [tierTitle(r, r.tier), tierDetail(r, r.tier, "kg")]
        .filter(Boolean)
        .join(", "),
    )
    .join(". ")}`;
