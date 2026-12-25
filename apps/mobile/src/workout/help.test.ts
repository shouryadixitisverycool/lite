import { describe, expect, it } from "vitest";
import {
  helpFrom,
  isAssisted,
  MAX_HELP_G,
  plannedHelp,
  plannedText,
  signed,
  sizeAs,
  spokenSize,
} from "./help";

describe("help kept as a weight below 0", () => {
  it("is only for assisted exercises", () => {
    expect(isAssisted("assistedBodyweight")).toBe(true);
    for (const kind of ["weightedBodyweight", "repsOnly", null, undefined])
      expect(isAssisted(kind)).toBe(false);
  });

  it("stores a typed size as help or added", () => {
    expect(signed(20_000, true)).toBe(-20_000);
    expect(signed(20_000, false)).toBe(20_000);
    // Not -0, which would read as another number.
    expect(Object.is(signed(0, true), 0)).toBe(true);
    // The server refuses more.
    expect(signed(600_000, true)).toBe(-MAX_HELP_G);
  });

  it("says in words what a row only shows", () => {
    expect(spokenSize(35, "kg", true)).toBe("35 kilograms of help");
    expect(spokenSize(7.5, "lb", true)).toBe("7.5 pounds of help");
    expect(spokenSize(5, "kg", false)).toBe("5 kilograms added");
  });

  it("compares last time only when it's the same kind", () => {
    expect(sizeAs(-20_000, true)).toBe(20_000);
    expect(sizeAs(20_000, false)).toBe(20_000);
    expect(sizeAs(20_000, true)).toBeNull();
    expect(sizeAs(-20_000, false)).toBeNull();
    // No help and nothing added are the same set.
    expect(sizeAs(0, true)).toBe(0);
    expect(sizeAs(0, false)).toBe(0);
    expect(sizeAs(null, true)).toBeNull();
  });

  it("keeps the pill where it was at 0 and with no weight", () => {
    expect(helpFrom(-5_000, false)).toBe(true);
    expect(helpFrom(5_000, true)).toBe(false);
    for (const before of [true, false])
      for (const grams of [0, null])
        expect(helpFrom(grams, before)).toBe(before);
  });

  it("switches a planned weight without losing its number", () => {
    expect(plannedText("20", true)).toBe("-20");
    expect(plannedText("-20", true)).toBe("-20");
    expect(plannedText("-22,5", false)).toBe("22,5");
    expect(plannedText("", true)).toBe("");
    expect(plannedHelp("-20", false)).toBe(true);
    expect(plannedHelp("22,5", true)).toBe(false);
    expect(plannedHelp("", true)).toBe(true);
    expect(plannedHelp("0", false)).toBe(false);
  });
});
