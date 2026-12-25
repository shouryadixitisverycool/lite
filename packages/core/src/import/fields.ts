import type { ExerciseKind, SetType } from "../protocol/types.ts";
import { GRAMS_PER_LB } from "../weight.ts";
import type { HevyCsvRow } from "./types.ts";

/**
 * Field mapping from docs/sync/import.md. Every function here turns any
 * string into a value the server accepts, so a strange file can't produce
 * `invalid` rejections.
 */

/**
 * Cuts `value` to at most `max` UTF-16 code units without splitting a
 * surrogate pair. The local writer checks `.length` and the server counts
 * runes, and a string that passes the first always passes the second.
 */
function cutToLength(value: string, max: number): string {
  if (value.length <= max) return value;
  let end = max;
  const last = value.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return value.slice(0, end);
}

/** Trim, drop NUL characters (the server rejects them), cut to `max`. Empty becomes `null`. */
export function cleanText(raw: string, max: number): string | null {
  const trimmed = raw.replaceAll("\u0000", "").trim();
  if (trimmed === "") return null;
  const cut = cutToLength(trimmed, max).trimEnd();
  return cut === "" ? null : cut;
}

const NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
// One or two digits after the comma: "12,5" is 12.5, "1,000" doesn't parse.
const COMMA_DECIMAL_RE = /^[+-]?\d+,\d{1,2}$/;

/** Parses a decimal number. Empty or anything that doesn't parse is `null`. */
export function parseNumber(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  let s = raw.trim();
  if (s === "") return null;
  if (COMMA_DECIMAL_RE.test(s)) s = s.replace(",", ".");
  if (!NUMBER_RE.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function clampInt(value: number, min: number, max: number): number {
  const r = Math.round(value);
  // Math.round(-0.4) is -0. Keep it a plain 0.
  return Math.min(max, Math.max(min, r)) + 0;
}

export const LIMITS = {
  weightG: [-500_000, 1_000_000],
  reps: [0, 1_000],
  durationS: [0, 86_400],
  distanceM: [0, 1_000_000],
} as const;

const METERS_PER_MILE = 1609.344;

export function mapWeightG(row: HevyCsvRow): number | null {
  const kg = parseNumber(row.weight_kg);
  if (kg !== null) return clampInt(kg * 1000, ...LIMITS.weightG);
  const lbs = parseNumber(row.weight_lbs);
  if (lbs !== null) return clampInt(lbs * GRAMS_PER_LB, ...LIMITS.weightG);
  return null;
}

export function mapReps(row: HevyCsvRow): number | null {
  const n = parseNumber(row.reps);
  return n === null ? null : clampInt(n, ...LIMITS.reps);
}

export function mapDurationS(row: HevyCsvRow): number | null {
  const n = parseNumber(row.duration_seconds);
  return n === null ? null : clampInt(n, ...LIMITS.durationS);
}

export function mapDistanceM(row: HevyCsvRow): number | null {
  const km = parseNumber(row.distance_km);
  if (km !== null) return clampInt(km * 1000, ...LIMITS.distanceM);
  const miles = parseNumber(row.distance_miles);
  if (miles !== null) {
    return clampInt(miles * METERS_PER_MILE, ...LIMITS.distanceM);
  }
  return null;
}

export function mapRpe(row: HevyCsvRow): number | null {
  const n = parseNumber(row.rpe);
  if (n === null) return null;
  const rounded = Math.round(n * 2) / 2;
  return rounded >= 1 && rounded <= 10 ? rounded : null;
}

// A Map, not an object literal: a cell like "constructor" must not find an
// inherited property.
const SET_TYPES: ReadonlyMap<string, SetType> = new Map([
  ["normal", "normal"],
  ["warmup", "warmup"],
  ["dropset", "drop"],
  ["failure", "failure"],
]);

export function mapSetType(raw: string): SetType {
  return SET_TYPES.get(raw.trim().toLowerCase()) ?? "normal";
}

/**
 * Custom exercise kind from one row's filled numbers, or `null` when the
 * row has none (keep looking at later rows). Order matters: first match wins.
 * "Reps only" means reps without weight, so reps with a duration is
 * `repsOnly`. "Duration only" means a duration with no weight or reps.
 */
export function kindFromRow(row: HevyCsvRow): ExerciseKind | null {
  const weight =
    parseNumber(row.weight_kg) !== null || parseNumber(row.weight_lbs) !== null;
  const distance =
    parseNumber(row.distance_km) !== null ||
    parseNumber(row.distance_miles) !== null;
  const reps = parseNumber(row.reps) !== null;
  const duration = parseNumber(row.duration_seconds) !== null;
  if (distance) return "distanceDuration";
  if (weight && reps) return "weightReps";
  if (weight && duration) return "weightDuration";
  if (weight) return "weightReps";
  if (reps) return "repsOnly";
  if (duration) return "duration";
  return null;
}

/**
 * The kind of the custom exercise for a raw title. Hevy's own assisted
 * exercises say so in the name, like "Pull Up (Assisted)", so their weight can
 * be help. Read from the title, so every export agrees.
 */
export function customKindFor(
  rawExerciseTitle: string,
  fromRows: ExerciseKind,
): ExerciseKind {
  const reps = fromRows === "weightReps" || fromRows === "repsOnly";
  return reps && /(?<!\bnon[- ])\bassisted\b/i.test(rawExerciseTitle)
    ? "assistedBodyweight"
    : fromRows;
}
