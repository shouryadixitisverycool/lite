// A friend as a figure: the lift they're on, or the muscles they worked lately.
import {
  betterLift,
  type FriendBody,
  type FriendWork,
  MUSCLES,
  type WeightUnit,
} from "@lite/core";
import type { Heat } from "../stage/engine";
import { heatForExercise } from "../stage/heat";
import { doingSet, type PersonFigure, standing } from "../stage/person-figure";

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

/** Standing, with what they worked lately. */
export const friendAtRest = (body: FriendBody | undefined): PersonFigure =>
  standing(heatOfWork(body?.work ?? []));

/** The lift they're on. They stand once it's been a while. */
export function friendLifting(
  body: FriendBody | undefined,
  unit: WeightUnit,
): PersonFigure {
  const lift = body?.lift;
  if (!lift) return friendAtRest(body);
  const { exercise, set, ageMs } = lift;
  if (ageMs < LIFTING_MS)
    return doingSet(
      exercise,
      { id: set.id, weightG: betterLift(set).weightG },
      unit,
    );
  return {
    ...standing(heatForExercise(exercise)),
    about: exercise.name,
    setId: set.id,
  };
}
