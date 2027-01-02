import { emptyExercisePrBests, type PrKind } from "@lite/core";
import { describe, expect, it } from "vitest";
import { tie } from "../ui/tie";
import { recordRows } from "../workout/summary-logic";
import { ranked, recordLine, topSet } from "./finished-lifts";

const row = (
  kind: PrKind,
  before: string | null,
  after: string,
  label: string = kind,
) => ({ kind, label, before, after, unit: "kg" });

describe("an exercise's records", () => {
  it("puts more weight first, and most in one set last", () => {
    const rows = [
      row("volume", "450", "500"),
      row("oneRm", "105", "116.5"),
      row("weight", "90", "100"),
    ];
    expect(ranked(rows).map(recordLine)).toEqual([
      "Heaviest yet 100\u00a0kg, was 90\u00a0kg",
      "Estimated max 116.5\u00a0kg, was 105\u00a0kg",
      "Most in one set 500\u00a0kg, was 450\u00a0kg",
    ]);
  });

  it("leaves out a gain that rounding hides, and the old best when there was none", () => {
    const rows = [row("oneRm", "105", "105"), row("weight", null, "60")];
    expect(ranked(rows).map(recordLine)).toEqual(["Heaviest yet 60\u00a0kg"]);
  });

  it("says less help in its own words", () => {
    const [less] = ranked([row("weight", "20", "15", "Help")]);
    expect(less?.label).toBe("Least help yet");
  });

  it("gives the old number its own unit, with help, without and for one rep", () => {
    const line = (
      kind: "weight" | "reps",
      was: number,
      now: number,
      helpG?: number,
    ) => {
      const best = (n: number) => ({ ...emptyExercisePrBests(), [kind]: n });
      const earned =
        helpG === undefined ? null : { weightG: helpG, before: was, reps: now };
      const rows = recordRows([kind], best(was), best(now), "kg", earned);
      return ranked(rows).map((r) => recordLine(r).replaceAll("\u00a0", " "));
    };
    expect(line("weight", -20_000, 5000)).toEqual([
      "Heaviest yet 5 kg, was 20 kg help",
    ]);
    expect(line("weight", 0, 5000)).toEqual(["Heaviest yet 5 kg, was no help"]);
    expect(line("weight", -20_000, 0)).toEqual([
      "First time without help, was 20 kg help",
    ]);
    expect(line("weight", -20_000, -15_000)).toEqual([
      "Least help yet 15 kg help, was 20 kg help",
    ]);
    expect(line("reps", 1, 5)).toEqual(["Most reps, 5 reps, was 1 rep"]);
    expect(line("reps", 8, 10, -20_000)).toEqual([
      "Most reps with 20 kg help, 10 reps, was 8 reps",
    ]);
  });
});

it("has the longest set of a timed exercise without a record", () => {
  const sets = [30, 90, 60].map((durationS) => ({
    type: "normal",
    weightG: null,
    reps: null,
    otherWeightG: null,
    otherReps: null,
    durationS,
    completedAt: "2026-06-10T18:00:00Z",
    otherCompletedAt: null,
    prKinds: [],
  })) as unknown as Parameters<typeof topSet>[0];
  expect(topSet(sets, null)?.durationS).toBe(90);
});

it("keeps a number and its unit together", () => {
  expect(tie("3 sets of 5, 12 reps")).toBe("3\u00a0sets of 5, 12\u00a0reps");
  expect(tie("87.5 kg")).toBe("87.5\u00a0kg");
  expect(tie("4 minutes")).toBe("4 minutes");
});
