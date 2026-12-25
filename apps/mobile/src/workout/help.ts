// Help from a band or a machine is a weight below 0. People see its size, never a minus.
// Free of React Native, so vitest runs it in Node.
import type { ExerciseKind, WeightUnit } from "@lite/core";

/** The most help a set can hold (data-model.md, `weightG`). */
export const MAX_HELP_G = 500_000;

/** Its number can be help. */
export const isAssisted = (kind: string | null | undefined): boolean =>
  kind === ("assistedBodyweight" satisfies ExerciseKind);

/** A size as the store keeps it. */
export const signed = (grams: number, help: boolean): number =>
  help && grams > 0 ? Math.max(-MAX_HELP_G, -grams) : grams;

/** The size of `grams` when it's help too, or added too. Null when it's the other one. */
export const sizeAs = (grams: number | null, help: boolean): number | null =>
  grams === null || (grams !== 0 && grams < 0 !== help)
    ? null
    : Math.abs(grams);

/** What a stored weight says the next number is. `before` holds at 0 and with no weight. */
export const helpFrom = (grams: number | null, before: boolean): boolean =>
  grams ? grams < 0 : before;

/**
 * A planned weight as it's typed in the routine editor, where help keeps a minus the person
 * never sees. A minus alone is no weight yet, with help picked.
 */
export const plannedHelp = (text: string, before: boolean): boolean =>
  text.startsWith("-") || (Number(text.replace(",", ".")) > 0 ? false : before);

/** `text` with that minus, or without it. */
export const plannedText = (text: string, help: boolean): string => {
  const size = text.replace(/^-+/, "");
  return help && size !== "" ? `-${size}` : size;
};

/** "35 kilograms of help" or "5 kilograms added", for a screen reader. */
export const spokenSize = (
  size: string | number,
  unit: WeightUnit,
  help: boolean,
): string =>
  `${size} ${unit === "kg" ? "kilograms" : "pounds"} ${help ? "of help" : "added"}`;
