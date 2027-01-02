import type { PrKind } from "@lite/core";
import { describe, expect, it } from "vitest";
import { tie } from "../ui/tie";
import { ranked, recordLine } from "./finished-lifts";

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
});

it("keeps a number and its unit together", () => {
  expect(tie("3 sets of 5, 12 reps")).toBe("3\u00a0sets of 5, 12\u00a0reps");
  expect(tie("87.5 kg")).toBe("87.5\u00a0kg");
  expect(tie("4 minutes")).toBe("4 minutes");
});
